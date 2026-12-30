const asyncWrapper = require('../../middleware/asyncWrapper');
const ErrorResponse = require('../../utils/ErrorResponse');
const Category = require('../../models/Category');
const Bookmark = require('../../models/Bookmark');
const { sequelize } = require('../../db');

// @desc      Delete category
// @route     DELETE /api/categories/:id
// @access    Public
const deleteCategory = asyncWrapper(async (req, res, next) => {
  const category = await Category.findOne({
    where: { id: req.params.id },
  });

  if (!category) {
    return next(
      new ErrorResponse(
        `Category with id of ${req.params.id} was not found`,
        404
      )
    );
  }

  // One transaction, awaited: the bookmarks used to be deleted in the
  // background, where a database error would have crashed the server.
  await sequelize.transaction(async (transaction) => {
    await Bookmark.destroy({ where: { categoryId: category.id }, transaction });
    await category.destroy({ transaction });
  });

  res.status(200).json({
    success: true,
    data: {},
  });
});

module.exports = deleteCategory;
